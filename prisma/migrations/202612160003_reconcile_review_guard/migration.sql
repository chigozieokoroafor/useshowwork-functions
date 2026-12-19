-- Restore the approved-content guard without touching rows or replacing triggers.
CREATE OR REPLACE FUNCTION calendar_post_review_media_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected_id TEXT;
BEGIN
 affected_id := CASE WHEN TG_OP='DELETE' THEN OLD."postId" ELSE NEW."postId" END;
 -- Lock the parent before testing approval so concurrent approvals cannot be bypassed.
 PERFORM id FROM "CalendarPost" WHERE id=affected_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM "CalendarPost" WHERE id=affected_id AND "approvalStatus"='APPROVED') THEN
  RAISE EXCEPTION 'APPROVED_CONTENT_LOCKED';
 END IF;
 -- This update serializes media changes against approval.
 UPDATE "CalendarPost" SET "internalReviewStatus"='PENDING',"internalReviewNote"=NULL,
  "internalReviewedAt"=NULL,"internalReviewedBy"=NULL,"internalReviewVersion"="internalReviewVersion"+1,
  "approvalStatus"='PENDING',"approvalNote"=NULL,"reviewedAt"=NULL,"updatedAt"=clock_timestamp()
 WHERE id=affected_id;
 IF TG_OP='UPDATE' AND OLD."postId" IS DISTINCT FROM NEW."postId" THEN
  RAISE EXCEPTION 'POST_ASSET_REASSIGNMENT_NOT_ALLOWED';
 END IF;
 RETURN NULL;
END $$;
