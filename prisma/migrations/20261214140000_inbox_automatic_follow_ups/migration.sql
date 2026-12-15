ALTER TABLE "SocialInboxSettings" ADD COLUMN "followUpPolicy" JSONB;
ALTER TABLE "SocialLeadConversation" ADD COLUMN "allowAutomaticFollowUp" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "followUpOptedOutAt" TIMESTAMP(3);
ALTER TABLE "SocialLeadMessage" ADD COLUMN "isFollowUp" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "InboxFollowUp" (
  "id" TEXT PRIMARY KEY,
  "conversationId" TEXT NOT NULL REFERENCES "SocialLeadConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "anchorMessageId" TEXT NOT NULL,
  "replyMessageId" TEXT NOT NULL,
  "controlVersion" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "step" INTEGER NOT NULL DEFAULT 1,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "dueAt" TIMESTAMP(3) NOT NULL,
  "claimedAt" TIMESTAMP(3),
  "processedAt" TIMESTAMP(3),
  "reason" TEXT
);
CREATE INDEX "InboxFollowUp_state_dueAt_idx" ON "InboxFollowUp"("state", "dueAt");
CREATE INDEX "InboxFollowUp_conversationId_state_idx" ON "InboxFollowUp"("conversationId", "state");
