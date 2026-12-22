ALTER TABLE "SocialConnection"
  ADD COLUMN "commentRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "commentSyncFailedAt" TIMESTAMP(3);

-- Publish a version change in the same transaction as the comment, even when
-- the webhook and browser are served by different processes.
CREATE FUNCTION showwork_comment_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE workspace TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
  UPDATE "SocialConnection" SET "commentRevision" = "commentRevision" + 1
    WHERE id = COALESCE(NEW."socialConnectionId", OLD."socialConnectionId")
    RETURNING "calendarId" INTO workspace;
  IF workspace IS NOT NULL AND TG_OP <> 'DELETE' AND NEW."requiresReview"
     AND (TG_OP = 'INSERT' OR NOT OLD."requiresReview") THEN
    INSERT INTO "WorkspaceNotification" ("calendarId","eventKey",kind,title,description)
      VALUES (workspace,'comment-review-' || NEW.id,'COMMENT_REVIEW','Comment needs review',
        CASE WHEN NEW."sendState" IN ('UNKNOWN','FAILED') THEN 'Check reply delivery in Comments.'
        ELSE 'Open Comments to review this conversation.' END)
      ON CONFLICT ("calendarId","eventKey") DO UPDATE SET "createdAt"=CURRENT_TIMESTAMP,description=EXCLUDED.description;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER comment_changed AFTER INSERT OR UPDATE OR DELETE ON "SocialPostComment"
FOR EACH ROW EXECUTE FUNCTION showwork_comment_changed();
