ALTER TABLE "CalendarPost" ADD COLUMN "commentAutoReplySince" TIMESTAMP(3);
ALTER TABLE "SocialAccountPost" ADD COLUMN "commentAutoReplySince" TIMESTAMP(3);

CREATE TABLE "SocialPostComment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "socialConnectionId" TEXT NOT NULL REFERENCES "SocialConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "platformPostId" TEXT NOT NULL,
  "providerCommentId" TEXT NOT NULL,
  "author" TEXT,
  "text" TEXT NOT NULL,
  "commentedAt" TIMESTAMP(3) NOT NULL,
  "replies" JSONB NOT NULL,
  "sentiment" TEXT,
  "intent" TEXT,
  "topic" TEXT,
  "suggestedReply" TEXT,
  "requiresReview" BOOLEAN NOT NULL DEFAULT false,
  "autoReplyAllowed" BOOLEAN NOT NULL DEFAULT false,
  "sendState" TEXT NOT NULL DEFAULT 'NONE',
  "sentReply" JSONB
);
CREATE UNIQUE INDEX "SocialPostComment_connection_post_provider_key" ON "SocialPostComment" ("socialConnectionId", "platformPostId", "providerCommentId");
CREATE INDEX "SocialPostComment_connection_post_commented_idx" ON "SocialPostComment" ("socialConnectionId", "platformPostId", "commentedAt");
