ALTER TABLE "ClientChangeEvent"
  ADD COLUMN "lastAttemptAt" TIMESTAMP(3),
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX "ClientChangeEvent_deliveredAt_createdAt_idx";
CREATE INDEX "ClientChangeEvent_deliveredAt_nextAttemptAt_idx"
  ON "ClientChangeEvent"("deliveredAt", "nextAttemptAt");
