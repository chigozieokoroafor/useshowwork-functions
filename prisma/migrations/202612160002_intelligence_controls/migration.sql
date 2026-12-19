-- Revocations must invalidate even rounded outputs whose displayed value stays the same.
ALTER TABLE intelligence.document ADD COLUMN inspected_by text, ADD COLUMN inspected_at timestamptz;
ALTER TABLE intelligence.answer ADD COLUMN notice_version integer NOT NULL DEFAULT 1;
CREATE INDEX intelligence_doc_survey ON intelligence.document ((config->'filters'->>'survey')) WHERE kind IN ('internal','commercial');
CREATE INDEX intelligence_doc_queue ON intelligence.document(status,created) WHERE kind='internal';
CREATE INDEX intelligence_doc_expiry ON intelligence.document(expires);
CREATE INDEX intelligence_audit_expiry ON intelligence.audit(created);
CREATE FUNCTION intelligence.invalidate_survey() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid text;
BEGIN
 IF TG_TABLE_NAME='answer' THEN sid:=OLD.survey; ELSE sid:=OLD.id; END IF;
 UPDATE intelligence.document SET artifact=NULL,status='revoked',approved_by=NULL
 WHERE kind IN ('internal','commercial') AND config->'filters'->>'survey'=sid AND status NOT IN ('rejected','revoked');
 RETURN OLD;
END $$;
CREATE TRIGGER invalidate_removed_answer AFTER DELETE OR UPDATE OF commercial ON intelligence.answer FOR EACH ROW EXECUTE FUNCTION intelligence.invalidate_survey();
CREATE TRIGGER invalidate_unpublished AFTER UPDATE OF published ON intelligence.survey FOR EACH ROW WHEN (NOT NEW.published) EXECUTE FUNCTION intelligence.invalidate_survey();

-- Changes in an owner's authority must stop future use immediately.
CREATE FUNCTION intelligence.owner_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM intelligence.binding WHERE calendar=NEW.id;
 RETURN NEW;
END $$;
CREATE TRIGGER intelligence_owner_changed AFTER UPDATE OF "managerId" ON "SocialCalendar" FOR EACH ROW WHEN (OLD."managerId" IS DISTINCT FROM NEW."managerId") EXECUTE FUNCTION intelligence.owner_changed();
CREATE FUNCTION intelligence.project_owner_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM intelligence.project WHERE project=NEW.id;
 RETURN NEW;
END $$;
CREATE TRIGGER intelligence_project_owner AFTER UPDATE OF "creatorId" ON "ManagedProject" FOR EACH ROW WHEN (OLD."creatorId" IS DISTINCT FROM NEW."creatorId") EXECUTE FUNCTION intelligence.project_owner_changed();
CREATE FUNCTION intelligence.deactivate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE intelligence.business SET verified=false WHERE owner=OLD.id;
 UPDATE intelligence.document SET artifact=NULL,status='revoked' WHERE (actor=OLD.id OR approved_by=OLD.id) AND kind IN ('internal','commercial');
 RETURN OLD;
END $$;
CREATE TRIGGER intelligence_disabled AFTER UPDATE OF "isDeactivated" ON "Creator" FOR EACH ROW WHEN (NEW."isDeactivated") EXECUTE FUNCTION intelligence.deactivate();
CREATE TRIGGER intelligence_deleted AFTER DELETE ON "Creator" FOR EACH ROW EXECUTE FUNCTION intelligence.deactivate();
CREATE UNIQUE INDEX intelligence_factor_once ON intelligence.audit(actor,reference) WHERE action='factor.verified';
