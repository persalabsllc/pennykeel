DROP TRIGGER IF EXISTS agent_schedule_on_create;
DROP TRIGGER IF EXISTS agent_schedule_on_enable;
DROP TRIGGER IF EXISTS agent_schedule_on_disable;
-- Persist the planning source for earlier simulated households without reviving payment grants.
UPDATE households SET snapshot=json_set(snapshot,'$.planning',json_object(
  'source','sample','primaryAccountId',json_extract(snapshot,'$.accounts[0].id'),
  'savingsAccountIds',json(COALESCE((SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(snapshot,'$.accounts')
    WHERE json_extract(value,'$.kind')='savings'),'[]')),'confirmed',json('true')))
WHERE json_type(snapshot,'$.planning') IS NULL AND json_extract(snapshot,'$.connection.enabled')=1
  AND json_extract(snapshot,'$.accounts[0].kind')='checking';
DELETE FROM agent_schedule;
CREATE TRIGGER planner_schedule_insert AFTER INSERT ON households
WHEN json_extract(NEW.snapshot,'$.planning.confirmed')=1
  AND (json_extract(NEW.snapshot,'$.planning.source')='plaid' OR
      (json_extract(NEW.snapshot,'$.planning.source')='sample' AND json_extract(NEW.snapshot,'$.connection.enabled')=1))
BEGIN INSERT OR IGNORE INTO agent_schedule(member_id) VALUES(NEW.member_id); END;
CREATE TRIGGER planner_schedule_update AFTER UPDATE OF snapshot ON households
WHEN json_extract(NEW.snapshot,'$.planning.confirmed')=1
  AND (json_extract(NEW.snapshot,'$.planning.source')='plaid' OR
      (json_extract(NEW.snapshot,'$.planning.source')='sample' AND json_extract(NEW.snapshot,'$.connection.enabled')=1))
BEGIN INSERT OR IGNORE INTO agent_schedule(member_id) VALUES(NEW.member_id); END;
CREATE TRIGGER planner_schedule_disable AFTER UPDATE OF snapshot ON households
WHEN NOT COALESCE(json_extract(NEW.snapshot,'$.planning.confirmed')=1
  AND (json_extract(NEW.snapshot,'$.planning.source')='plaid' OR
      (json_extract(NEW.snapshot,'$.planning.source')='sample' AND json_extract(NEW.snapshot,'$.connection.enabled')=1)),0)
BEGIN DELETE FROM agent_schedule WHERE member_id=NEW.member_id; END;
INSERT OR IGNORE INTO agent_schedule(member_id) SELECT member_id FROM households
WHERE json_extract(snapshot,'$.planning.confirmed')=1 AND (json_extract(snapshot,'$.planning.source')='plaid'
  OR (json_extract(snapshot,'$.planning.source')='sample' AND json_extract(snapshot,'$.connection.enabled')=1));
