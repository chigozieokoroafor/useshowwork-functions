ALTER TABLE "SocialConnection"
  ADD COLUMN "metaAuthorizationAppId" TEXT,
  ADD COLUMN "metaAuthorizationSubjectId" TEXT,
  ADD COLUMN "metaAuthorizedAt" TIMESTAMP(3);

CREATE INDEX "SocialConnection_meta_authorization_idx"
  ON "SocialConnection"("metaAuthorizationAppId", "metaAuthorizationSubjectId");

CREATE TABLE "MetaDataRequest" (
  "id" TEXT PRIMARY KEY,
  "appId" TEXT NOT NULL,
  "subjectId" TEXT,
  "subjectKey" TEXT NOT NULL,
  "platforms" TEXT[] NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
  "requestedAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  "resolvedBy" TEXT,
  "retentionReason" TEXT
);
CREATE INDEX "MetaDataRequest_status_receivedAt_idx" ON "MetaDataRequest"("status", "receivedAt");
CREATE INDEX "MetaDataRequest_appId_subjectKey_requestedAt_idx" ON "MetaDataRequest"("appId", "subjectKey", "requestedAt");
