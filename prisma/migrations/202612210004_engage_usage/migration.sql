CREATE TABLE "EngageModelSetting" (
  "id" TEXT PRIMARY KEY CHECK ("id" = 'default'),
  "model" TEXT NOT NULL CHECK ("model" IN ('gpt-4.1', 'gpt-4.1-mini'))
);
CREATE TABLE "EngageAiUsage" (
  "id" TEXT PRIMARY KEY,
  "calendarId" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "inputTokens" INTEGER,
  "cachedTokens" INTEGER,
  "outputTokens" INTEGER,
  "costNanoUsd" BIGINT,
  "latencyMs" INTEGER NOT NULL,
  "status" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "EngageAiUsage_calendarId_createdAt_idx" ON "EngageAiUsage" ("calendarId","createdAt");
