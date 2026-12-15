ALTER TABLE "SocialLeadMessage" ADD COLUMN "isImportedHistory" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WhatsAppCoexistenceSync" (
  "connectionId" TEXT PRIMARY KEY REFERENCES "SocialConnection"("id") ON DELETE CASCADE,
  "historyStatus" TEXT NOT NULL DEFAULT 'OFF',
  "contactsStatus" TEXT NOT NULL DEFAULT 'OFF',
  "historyProgress" INTEGER NOT NULL DEFAULT 0,
  "historyRequestId" TEXT,
  "contactsRequestId" TEXT,
  "importedMessages" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "WhatsAppSyncBatch" (
  "id" TEXT PRIMARY KEY,
  "connectionId" TEXT NOT NULL REFERENCES "WhatsAppCoexistenceSync"("connectionId") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "payload" JSONB,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WhatsAppSyncBatch_availableAt_createdAt_idx" ON "WhatsAppSyncBatch"("availableAt", "createdAt");
CREATE INDEX "WhatsAppSyncBatch_connectionId_kind_idx" ON "WhatsAppSyncBatch"("connectionId", "kind");

CREATE TABLE "WhatsAppSyncedContact" (
  "connectionId" TEXT NOT NULL REFERENCES "WhatsAppCoexistenceSync"("connectionId") ON DELETE CASCADE,
  "participantId" TEXT NOT NULL,
  "name" TEXT,
  "removed" BOOLEAN NOT NULL DEFAULT false,
  "eventAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("connectionId", "participantId")
);
