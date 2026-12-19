-- Private namespace deliberately outside Prisma's public schema.
CREATE SCHEMA intelligence;
REVOKE ALL ON SCHEMA intelligence FROM PUBLIC;
CREATE TABLE intelligence.business(
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text, owner text NOT NULL REFERENCES "Creator"(id) ON DELETE CASCADE,
 name text NOT NULL, industry text NOT NULL, country text NOT NULL, city text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(), joined timestamptz, verified boolean NOT NULL DEFAULT false,
 CHECK(length(trim(name)) BETWEEN 1 AND 160 AND length(city) BETWEEN 1 AND 80 AND country ~ '^[A-Z]{2}$')
);
CREATE INDEX business_owner ON intelligence.business(owner);
CREATE TABLE intelligence.binding(calendar text PRIMARY KEY REFERENCES "SocialCalendar"(id) ON DELETE CASCADE,
 business text NOT NULL REFERENCES intelligence.business(id) ON DELETE CASCADE);
CREATE INDEX business_bound ON intelligence.binding(business);
CREATE TABLE intelligence.policy(source text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
 evidence text NOT NULL DEFAULT '', expires timestamptz);
INSERT INTO intelligence.policy(source) VALUES ('workflow'),('pulse'),('commercial');
CREATE TABLE intelligence.audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor text NOT NULL,action text NOT NULL, reference text, created timestamptz DEFAULT now());
CREATE TABLE intelligence.event(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, business text NOT NULL REFERENCES intelligence.business ON DELETE CASCADE,
 calendar text REFERENCES intelligence.binding ON DELETE CASCADE, kind text NOT NULL CHECK(kind IN ('joined','content','revision','approval','ai','team','project','task','late')),
 occurred timestamptz NOT NULL DEFAULT now(),dedupe text UNIQUE NOT NULL, value numeric NOT NULL DEFAULT 1 CHECK(value BETWEEN 0 AND 720),
 source text NOT NULL DEFAULT 'workflow' CHECK(source='workflow'),scope text NOT NULL DEFAULT 'cross-business' CHECK(scope='cross-business'),
 purpose text NOT NULL DEFAULT 'workflow research', version int NOT NULL DEFAULT 1, backfilled boolean NOT NULL DEFAULT false,
 industry text NOT NULL,country text NOT NULL,city text NOT NULL);
CREATE INDEX intel_time ON intelligence.event(occurred,business);
CREATE INDEX intel_business ON intelligence.event(business,calendar);
CREATE INDEX intel_calendar ON intelligence.event(calendar);
CREATE INDEX research_audit_actor ON intelligence.audit(actor,created DESC);
CREATE TABLE intelligence.survey(id text PRIMARY KEY DEFAULT gen_random_uuid()::text,title text NOT NULL, questions jsonb NOT NULL, target jsonb NOT NULL,
 starts date NOT NULL, ends date NOT NULL CHECK(ends>=starts), published boolean DEFAULT false);
CREATE TABLE intelligence.answer(survey text REFERENCES intelligence.survey ON DELETE CASCADE,business text REFERENCES intelligence.business ON DELETE CASCADE,
 answers jsonb NOT NULL, commercial boolean NOT NULL DEFAULT false, created timestamptz DEFAULT now(), PRIMARY KEY(survey,business));
CREATE INDEX answer_business ON intelligence.answer(business);
CREATE TABLE intelligence.document(id text PRIMARY KEY DEFAULT gen_random_uuid()::text, actor text NOT NULL,kind text NOT NULL, config jsonb NOT NULL,
 status text NOT NULL DEFAULT 'saved', created timestamptz DEFAULT now(), digest text, approved_by text, expires timestamptz, artifact bytea, lease timestamptz);
CREATE INDEX document_owner ON intelligence.document(actor,created DESC);
CREATE TABLE intelligence.fact(business text REFERENCES intelligence.business ON DELETE CASCADE,month date,industry text,country text,city text,
 kind text, amount numeric NOT NULL,observations int NOT NULL,backfilled boolean NOT NULL, refreshed timestamptz DEFAULT now(),
 PRIMARY KEY(business,month,kind,industry,country,city));
CREATE INDEX fact_period ON intelligence.fact(month,kind);
CREATE FUNCTION intelligence.cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM intelligence.fact WHERE business=OLD.business;
 DELETE FROM intelligence.business WHERE id=OLD.business AND NOT EXISTS(SELECT FROM intelligence.binding WHERE business=OLD.business);
 RETURN OLD;
END $$;
CREATE TRIGGER intel_unbound AFTER DELETE ON intelligence.binding FOR EACH ROW EXECUTE FUNCTION intelligence.cleanup();

-- Successful writes only. Capture structured application transitions, never post or feedback text.
CREATE FUNCTION intelligence.observe() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c text; k text; d text; n numeric:=1; b intelligence.business%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT FROM intelligence.policy WHERE source='workflow' AND enabled AND expires>now()) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='CalendarPost' THEN
   c:=NEW."calendarId";
   IF NEW."isAiDraft" OR NEW."deletedAt" IS NOT NULL THEN RETURN NEW; END IF;
   IF TG_OP='INSERT' OR OLD."isAiDraft" THEN k:='content'; d:='content:'||NEW.id;
   ELSIF NEW."approvalStatus" IS DISTINCT FROM OLD."approvalStatus" THEN
    d:='decision:'||NEW.id||':'||NEW."reviewedAt";
    IF NEW."approvalStatus"='NEEDS_REVISION' THEN k:='revision';
    ELSIF NEW."approvalStatus"='APPROVED' AND NEW."internalReviewStatus"='APPROVED' AND NEW."internalReviewedAt" IS NOT NULL THEN
      k:='approval'; n:=extract(epoch from NEW."reviewedAt"-NEW."internalReviewedAt")/3600;
    END IF;
   END IF;
 ELSE
   SELECT "calendarId" INTO c FROM "CalendarPost" WHERE id=NEW."postId" AND "deletedAt" IS NULL;
   k:=CASE WHEN TG_TABLE_NAME='CalendarPostAiGeneration' THEN 'ai' ELSE 'team' END;
   d:=k||':'||NEW.id;
 END IF;
 IF k IS NULL OR d IS NULL OR n IS NULL OR n NOT BETWEEN 0 AND 720 THEN RETURN NEW; END IF;
 SELECT x.* INTO b FROM intelligence.business x JOIN intelligence.binding l ON l.business=x.id JOIN "SocialCalendar" s ON s.id=l.calendar
 WHERE l.calendar=c AND x.owner=s."managerId" AND x.joined<=now() AND x.verified FOR SHARE OF x;
 IF FOUND THEN
 IF k='approval' THEN IF NEW."internalReviewedAt" AT TIME ZONE 'UTC'<b.joined THEN RETURN NEW; END IF; END IF;
 INSERT INTO intelligence.event(business,calendar,kind,dedupe,value,industry,country,city)
 VALUES(b.id,c,k,md5(d),n,b.industry,b.country,b.city) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intel_content AFTER INSERT OR UPDATE OF "isAiDraft","approvalStatus" ON "CalendarPost" FOR EACH ROW EXECUTE FUNCTION intelligence.observe();
CREATE TRIGGER intel_ai AFTER INSERT ON "CalendarPostAiGeneration" FOR EACH ROW EXECUTE FUNCTION intelligence.observe();
CREATE TRIGGER intel_team AFTER INSERT ON "CalendarPostTeamFeedback" FOR EACH ROW EXECUTE FUNCTION intelligence.observe();

CREATE TABLE intelligence.project(
 project text PRIMARY KEY REFERENCES "ManagedProject"(id) ON DELETE CASCADE,
 business text NOT NULL REFERENCES intelligence.business(id) ON DELETE CASCADE,
 linked timestamptz NOT NULL DEFAULT now());
CREATE INDEX project_business ON intelligence.project(business);
ALTER TABLE intelligence.event ADD COLUMN project text REFERENCES intelligence.project ON DELETE CASCADE;
CREATE INDEX event_project ON intelligence.event(project);
CREATE FUNCTION intelligence.project_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid text; k text; n numeric; started timestamp; b intelligence.business%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='Task' THEN
   IF NEW."completedAt" IS NULL OR OLD."completedAt" IS NOT NULL THEN RETURN NEW; END IF;
   pid:=NEW."managedProjectId"; k:='task'; started:=NEW."createdAt";
   n:=extract(epoch from NEW."completedAt"-started)/86400;
 ELSE
   IF NEW.status<>'COMPLETED' OR OLD.status='COMPLETED' THEN RETURN NEW; END IF;
   pid:=NEW.id; k:='project';started:=NEW."createdAt";
   n:=extract(epoch from (now() AT TIME ZONE 'UTC')-started)/86400;
 END IF;
 IF n NOT BETWEEN 0 AND 720 THEN RETURN NEW; END IF;
 SELECT x.* INTO b FROM intelligence.business x JOIN intelligence.project l ON x.id=l.business
 JOIN "ManagedProject" m ON l.project=m.id JOIN intelligence.policy p ON p.source='workflow' AND p.enabled AND p.expires>now()
 WHERE l.project=pid AND m."creatorId"=x.owner AND x.verified AND x.joined<=started AT TIME ZONE 'UTC' FOR SHARE OF x;
 IF NOT FOUND THEN RETURN NEW; END IF;
 INSERT INTO intelligence.event(business,project,kind,dedupe,value,industry,country,city)
 VALUES(b.id,pid,k,md5(k||':'||NEW.id),n,b.industry,b.country,b.city) ON CONFLICT DO NOTHING;
 IF k='task' THEN
 IF NEW."dueDate"<NEW."completedAt" THEN
 INSERT INTO intelligence.event(business,project,kind,dedupe,industry,country,city)
 VALUES(b.id,pid,'late',md5('late:'||NEW.id),b.industry,b.country,b.city) ON CONFLICT DO NOTHING;
 END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intelligence_project_complete AFTER UPDATE OF status ON "ManagedProject" FOR EACH ROW EXECUTE FUNCTION intelligence.project_event();
CREATE TRIGGER intelligence_task_complete AFTER UPDATE OF "completedAt" ON "Task" FOR EACH ROW EXECUTE FUNCTION intelligence.project_event();
CREATE FUNCTION intelligence.clear_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM intelligence.fact WHERE business=OLD.business AND kind IN ('project','task','late');
 RETURN OLD;
END $$;
CREATE TRIGGER project_removed AFTER DELETE ON intelligence.project FOR EACH ROW EXECUTE FUNCTION intelligence.clear_project();
