ALTER TABLE "SocialLeadConversation"
  ADD COLUMN "assignedCreatorId" TEXT,
  ADD COLUMN "waitingSince" TIMESTAMP(3),
  ADD COLUMN "responseStage" INTEGER NOT NULL DEFAULT -1,
  ADD COLUMN "responseVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "reopenWithTeam" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "SocialLeadConversation_waitingSince_idx" ON "SocialLeadConversation"("waitingSince");

ALTER TABLE "InboxHandoffNotification" ADD COLUMN "responseStage" INTEGER NOT NULL DEFAULT -1;
DROP INDEX "inbox_handoff_recipient_event_key";
CREATE UNIQUE INDEX "inbox_handoff_recipient_event_key"
  ON "InboxHandoffNotification"("conversationId", "eventVersion", "recipientId", "responseStage");

ALTER TABLE "SocialInboxSettings" ADD COLUMN "responsePolicy" JSONB;
