ALTER TABLE "CommentActivity" ADD COLUMN "response" TEXT, ADD COLUMN "input" TEXT;
CREATE TABLE "CommentPoll" (
 "connectionId" TEXT NOT NULL REFERENCES "SocialConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "postId" TEXT NOT NULL, "nextAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("connectionId","postId")
);
CREATE INDEX "CommentPoll_nextAt_idx" ON "CommentPoll"("nextAt");
ALTER TABLE "SocialPostComment" ADD COLUMN "knowledgeVersion" TEXT;
