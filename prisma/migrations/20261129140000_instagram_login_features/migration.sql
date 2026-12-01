ALTER TABLE "InstagramLoginConnection" ADD COLUMN "tokenScopes" TEXT NOT NULL DEFAULT 'instagram_business_basic';
ALTER TABLE "SocialConnection" ADD COLUMN "instagramLoginSubjectId" TEXT, ADD COLUMN "instagramLoginAuthorizedAt" TIMESTAMP(3);
CREATE INDEX "SocialConnection_instagramLoginSubjectId_idx" ON "SocialConnection"("instagramLoginSubjectId");
