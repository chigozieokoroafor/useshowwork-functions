ALTER TABLE "SocialAccountPost" ADD COLUMN IF NOT EXISTS "checkpoints" JSONB;
-- Bounded observations on the existing workspace row, removed with that row.
CREATE OR REPLACE FUNCTION capture_post_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  age_hours double precision := extract(epoch FROM (NEW."metricsUpdatedAt" - NEW."publishedAt")) / 3600;
  target integer;
BEGIN
  IF NEW."metricsUpdatedAt" IS NULL OR coalesce(NEW.reach,NEW.views,NEW.engagement,NEW.likes,NEW.shares,NEW.saves) IS NULL THEN RETURN NEW; END IF;
  FOREACH target IN ARRAY ARRAY[24,72,168] LOOP
    IF abs(age_hours-target) <= 6 AND abs(age_hours-target) < coalesce(abs((NEW.checkpoints->target::text->>'hours')::double precision-target),7) THEN
      NEW.checkpoints := coalesce(NEW.checkpoints,'{}'::jsonb) || jsonb_build_object(target::text,jsonb_build_object(
        'hours', age_hours,'reach',NEW.reach,'views',NEW.views,'engagement',NEW.engagement,
        'likes',NEW.likes,'comments',NEW.comments,'shares',NEW.shares,'saves',NEW.saves));
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER social_post_checkpoint BEFORE INSERT OR UPDATE OF "metricsUpdatedAt" ON "SocialAccountPost"
FOR EACH ROW EXECUTE FUNCTION capture_post_checkpoint();
