ALTER TABLE "SocialPostComment"
 ADD COLUMN "assignedTo" TEXT,
 ADD COLUMN "resolvedAt" TIMESTAMP(3),
 ADD COLUMN "replyBy" TEXT,
 ADD COLUMN "automatic" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "liked" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "avatar" TEXT,
 ADD COLUMN "originalUrl" TEXT,
 ADD COLUMN "leadId" TEXT REFERENCES "CalendarLead"(id) ON DELETE SET NULL;
CREATE TABLE "PostCommentNote" (
 id TEXT PRIMARY KEY, "commentId" TEXT NOT NULL REFERENCES "SocialPostComment"(id) ON DELETE CASCADE,
 "actorId" TEXT NOT NULL, body TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PostCommentNote_commentId_createdAt_idx" ON "PostCommentNote" ("commentId","createdAt");
ALTER TABLE "SocialConnection" ADD COLUMN "commentsSyncedAt" TIMESTAMP(3);
ALTER TABLE "SocialAccountPost" ADD COLUMN "commentThumbnail" TEXT;
