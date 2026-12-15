-- "Publish now" advances only the operational publish time. It must not
-- invalidate already completed editorial/client reviews when content is intact.
CREATE OR REPLACE FUNCTION calendar_post_internal_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  immediate_tiktok_publish BOOLEAN := FALSE;
BEGIN
  IF TG_OP='UPDATE' THEN
    immediate_tiktok_publish :=
      OLD."internalReviewStatus"='APPROVED'
      AND OLD."approvalStatus"='APPROVED'
      AND NOT OLD."isAiDraft"
      AND NEW."internalReviewStatus"='APPROVED'
      AND NEW."approvalStatus"='APPROVED'
      AND NOT NEW."isAiDraft"
      AND OLD."tikTokPublishStatus"='NOT_SCHEDULED'
      AND NEW."tikTokPublishStatus"='SCHEDULED'
      AND NEW."postDate" IS DISTINCT FROM OLD."postDate"
      AND ROW(NEW.platform,NEW."postType",NEW.category,NEW.caption,NEW.hook,NEW.script,NEW."contentIdea",NEW.cta,NEW.hashtags,NEW."taggedAccounts",NEW."linkUrl",NEW."isAiDraft")
        IS NOT DISTINCT FROM ROW(OLD.platform,OLD."postType",OLD.category,OLD.caption,OLD.hook,OLD.script,OLD."contentIdea",OLD.cta,OLD.hashtags,OLD."taggedAccounts",OLD."linkUrl",OLD."isAiDraft");

    IF ROW(NEW."postDate",NEW.platform,NEW."postType",NEW.category,NEW.caption,NEW.hook,NEW.script,NEW."contentIdea",NEW.cta,NEW.hashtags,NEW."taggedAccounts",NEW."linkUrl",NEW."isAiDraft")
      IS DISTINCT FROM ROW(OLD."postDate",OLD.platform,OLD."postType",OLD.category,OLD.caption,OLD.hook,OLD.script,OLD."contentIdea",OLD.cta,OLD.hashtags,OLD."taggedAccounts",OLD."linkUrl",OLD."isAiDraft")
      AND NOT immediate_tiktok_publish THEN
      IF OLD."approvalStatus"='APPROVED' THEN RAISE EXCEPTION 'APPROVED_CONTENT_LOCKED'; END IF;
      NEW."internalReviewStatus":='PENDING';
      NEW."internalReviewNote":=NULL;
      NEW."internalReviewedAt":=NULL;
      NEW."internalReviewedBy":=NULL;
      NEW."internalReviewVersion":=OLD."internalReviewVersion"+1;
      NEW."approvalStatus":='PENDING';
      NEW."approvalNote":=NULL;
      NEW."reviewedAt":=NULL;
    END IF;
  END IF;

  IF NEW."internalReviewStatus"<>'APPROVED' AND (NEW."approvalStatus"='APPROVED'
    OR NEW."publishStatus" IN ('SCHEDULED','PUBLISHING','PUBLISHED')
    OR NEW."instagramPublishStatus" IN ('SCHEDULED','PUBLISHING','PUBLISHED')
    OR NEW."tikTokPublishStatus" IN ('SCHEDULED','PUBLISHING','PUBLISHED')) THEN
    RAISE EXCEPTION 'INTERNAL_REVIEW_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
