ALTER TABLE "InstagramLoginConnection"
  ADD COLUMN "subjectId" TEXT,
  ADD COLUMN "authorizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "InstagramLoginConnection_subjectId_idx" ON "InstagramLoginConnection"("subjectId");
CREATE INDEX "InstagramLoginConnection_accountId_idx" ON "InstagramLoginConnection"("accountId");
