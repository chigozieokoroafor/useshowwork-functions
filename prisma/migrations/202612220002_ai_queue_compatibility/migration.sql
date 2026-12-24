-- Older installations have the required timestamp but no optional worker fields.
-- Retain existing job data and allow the previous worker to finish during rollout.
ALTER TABLE "AiGenerationJob"
  ADD COLUMN IF NOT EXISTS "payload" JSONB,
  ADD COLUMN IF NOT EXISTS "error" TEXT,
  ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "AiGenerationJob" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
