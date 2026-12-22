CREATE TABLE "CommentPolicy" (
 "calendarId" TEXT PRIMARY KEY REFERENCES "SocialCalendar"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "config" JSONB NOT NULL, "revision" INTEGER NOT NULL DEFAULT 1,
 "actor" TEXT NOT NULL, "changedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "CommentActivity" (
 "id" TEXT PRIMARY KEY, "commentId" TEXT NOT NULL REFERENCES "SocialPostComment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "connectionId" TEXT NOT NULL, "action" TEXT NOT NULL, "reason" TEXT NOT NULL,
 "actor" TEXT, "revision" INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CommentActivity_connectionId_createdAt_idx" ON "CommentActivity"("connectionId","createdAt");
CREATE INDEX "CommentActivity_commentId_createdAt_idx" ON "CommentActivity"("commentId","createdAt");

CREATE TABLE "CommentContact" (
 "commentId" TEXT PRIMARY KEY REFERENCES "SocialPostComment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "identity" TEXT NOT NULL
);
CREATE INDEX "CommentContact_identity_idx" ON "CommentContact"("identity");
