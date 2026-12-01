CREATE TABLE "InstagramLoginConnection" (
    "id" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "slot" TEXT NOT NULL CHECK ("slot" IN ('ACTIVE', 'PENDING')),
    "actorId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "accessToken" TEXT NOT NULL,
    "tokenExpiresAt" TIMESTAMP(3) NOT NULL,
    "confirmBy" TIMESTAMP(3),
    CONSTRAINT "InstagramLoginConnection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InstagramLoginConnection_calendarId_fkey" FOREIGN KEY ("calendarId") REFERENCES "SocialCalendar"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "InstagramLoginConnection_calendarId_slot_key" ON "InstagramLoginConnection"("calendarId", "slot");
