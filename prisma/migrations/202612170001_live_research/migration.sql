BEGIN;
CREATE TABLE intelligence.participation (
 business text REFERENCES intelligence.business ON DELETE CASCADE,
 purpose text CHECK(purpose IN ('workflow','benchmark','pulse','social','consumer','commercial')),
 version int NOT NULL DEFAULT 1, granted timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(business,purpose));
-- Retain existing, explicit operational enrolments only.
INSERT INTO intelligence.participation(business,purpose,granted)
 SELECT id,'workflow',joined FROM intelligence.business WHERE joined IS NOT NULL;
CREATE TABLE intelligence.receipt (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,business text NOT NULL,purpose text NOT NULL,
 actor text NOT NULL,version int NOT NULL,approved boolean NOT NULL,created timestamptz NOT NULL DEFAULT now());
CREATE TABLE intelligence.response (
 survey text REFERENCES intelligence.survey ON DELETE CASCADE,
 receipt text PRIMARY KEY,participant text NOT NULL,answers jsonb NOT NULL,
 country text NOT NULL,city text NOT NULL,industry text NOT NULL,
 version int NOT NULL,created timestamptz NOT NULL DEFAULT now(),synthetic boolean NOT NULL DEFAULT false,
 UNIQUE(survey,participant), CHECK(NOT synthetic OR current_database()='showwork_development'));
CREATE INDEX response_retention ON intelligence.response(created);
CREATE TABLE intelligence.throttle(bucket text PRIMARY KEY,hits int NOT NULL,expires timestamptz NOT NULL);
CREATE TABLE intelligence.campaign (
 parent text REFERENCES intelligence.survey ON DELETE CASCADE, starts date, child text UNIQUE REFERENCES intelligence.survey ON DELETE CASCADE,
 PRIMARY KEY(parent,starts));
CREATE TABLE intelligence.rights (
 provider text,metric text,purpose text CHECK(purpose IN ('internal','benchmark','commercial')),
 evidence text NOT NULL CHECK(length(trim(evidence))>=12),reviewer text NOT NULL,
 approved timestamptz NOT NULL DEFAULT now(),expires timestamptz NOT NULL,
 PRIMARY KEY(provider,metric,purpose),CHECK(expires>approved));
CREATE TABLE intelligence.social_demo (
 business text REFERENCES intelligence.business ON DELETE CASCADE,provider text,month date,followers int NOT NULL CHECK(followers>=0),
 PRIMARY KEY(business,provider,month),CHECK(current_database()='showwork_development' AND business LIKE 'demo-panel-%'));
CREATE TABLE intelligence.health (
 day date,provider text,state text NOT NULL,scopes jsonb NOT NULL,missing jsonb NOT NULL,synced timestamptz,available jsonb NOT NULL,
 PRIMARY KEY(day,provider));
CREATE TABLE intelligence.purchase (
 reference text PRIMARY KEY, business text NOT NULL REFERENCES intelligence.business ON DELETE CASCADE,
 provider text NOT NULL,occurred timestamptz NOT NULL,consent text NOT NULL,created timestamptz NOT NULL DEFAULT now());
CREATE INDEX purchase_period ON intelligence.purchase(occurred,business);
CREATE FUNCTION intelligence.invalidate_response() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE intelligence.document SET status='revoked',artifact=NULL,approved_by=NULL
 WHERE kind IN ('internal','commercial') AND config->'filters'->>'survey'=OLD.survey AND status<>'revoked';
 RETURN OLD;
END $$;
CREATE TRIGGER response_removed AFTER DELETE ON intelligence.response FOR EACH ROW EXECUTE FUNCTION intelligence.invalidate_response();
ALTER TABLE intelligence.event DROP CONSTRAINT event_kind_check;
ALTER TABLE intelligence.event ADD CONSTRAINT event_kind_check CHECK(kind IN ('joined','content','revision','approval','ai','team','project','task','late','published'));
CREATE FUNCTION intelligence.publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."isAiDraft" OR NEW."deletedAt" IS NOT NULL OR NOT EXISTS(SELECT FROM intelligence.policy WHERE source='workflow' AND enabled AND expires>now()) THEN RETURN NEW; END IF;
 INSERT INTO intelligence.event(business,calendar,kind,dedupe,industry,country,city)
 SELECT b.id,l.calendar,'published',md5('published:'||NEW.id),b.industry,b.country,b.city
 FROM intelligence.binding l JOIN intelligence.business b ON b.id=l.business JOIN "SocialCalendar" c ON c.id=l.calendar
 WHERE l.calendar=NEW."calendarId" AND b.verified AND b.owner=c."managerId" AND b.joined<=now() AND NEW."createdAt" AT TIME ZONE 'UTC'>=b.joined
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER research_published AFTER UPDATE OF "publishStatus","instagramPublishStatus","tikTokPublishStatus" ON "CalendarPost" FOR EACH ROW
 WHEN ((NEW."publishStatus"='PUBLISHED' AND OLD."publishStatus" IS DISTINCT FROM NEW."publishStatus") OR
 (NEW."instagramPublishStatus"='PUBLISHED' AND OLD."instagramPublishStatus" IS DISTINCT FROM NEW."instagramPublishStatus") OR
 (NEW."tikTokPublishStatus"='PUBLISHED' AND OLD."tikTokPublishStatus" IS DISTINCT FROM NEW."tikTokPublishStatus"))
 EXECUTE FUNCTION intelligence.publication();
COMMIT;
