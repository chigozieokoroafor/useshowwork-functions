CREATE TABLE "OccasionPreference" (
  "calendarId" TEXT PRIMARY KEY REFERENCES "SocialCalendar"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "market" TEXT NOT NULL,
  "preferences" JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "OccasionPreference_market_idx" ON "OccasionPreference"("market");
CREATE TABLE "OccasionCache" (
  "market" TEXT NOT NULL, "year" INTEGER NOT NULL,
  "events" JSONB NOT NULL DEFAULT '[]',
  "refreshedAt" TIMESTAMP(3), "researchedAt" TIMESTAMP(3), "nextCheck" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lease" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "failures" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("market","year")
);
CREATE INDEX "OccasionCache_nextCheck_idx" ON "OccasionCache"("nextCheck");
